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
 * - Halfway (issue #1977): one contract on `race.halfway.crossed`, whose script
 *   adds what is left through the `raceMarks.halfwayLeft` var.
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
 * lost. The marks share one `family` and one `supersedeGroup`: a newer mark
 * makes the older one untrue, playing or waiting. A mark may wait longer than
 * the engine's default ({@link RACE_MARK_MAX_QUEUE_WAIT_MS}), because a car
 * alongside holds the radio for the spotter, and its speak-time gate drops it
 * once it is no longer true, which on a short oval is within the wait. The
 * engine asks that gate once, so a mark cut after it began would come back
 * unchecked: `dropWhenCut` ends it instead (a re-gated replay is #1774). A
 * full-course caution silences nothing here (the epic spec's decision 6).
 *
 * **Halfway and a mark.** A mark that falls on the race's midpoint arrives
 * flagged `atHalfway`, up to half a minute after the halfway event. It stays
 * quiet when that call was made, which says the same number, and is called like
 * any other when it was not: switched off, no line in the voice, or the driver
 * out of the car at that moment (`isHalfwayCalled`). So that nothing takes the
 * number with it, the halfway call has a family of its own and is not dropped as
 * a mark is.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type {
  CalloutIdOf,
  RACE_HALFWAY_CALLOUTS,
  RACE_LAPS_LEFT_CALLOUTS,
  RACE_TIME_LEFT_CALLOUTS,
} from "@iracedeck/callout-settings";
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

/** What the marks read besides: whether the halfway call speaks for a mark on the midpoint. */
export type RaceCountdownContractDeps = RaceMarkContractDeps & {
  /** Whether the latest halfway event was called: its gates passed as it arrived and the voice has a line for it. */
  isHalfwayCalled: () => boolean;
};

/** Deps that read nothing, for the id lists below: a contract's id never depends on them. */
const NO_READS: RaceCountdownContractDeps = {
  getSessionClass: () => null,
  getLatestTelemetry: () => null,
  isHalfwayCalled: () => false,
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
export function buildRaceLapsLeftContracts(deps: RaceCountdownContractDeps): readonly ScenarioContract[] {
  const liveRaceCar = createLiveRaceCar(deps.getSessionClass);

  return RACE_LAPS_REMAINING_MARKS.map((count) =>
    raceMarkContract(
      `laps-left-${count}`,
      {
        event: "race.lapsRemaining.crossed",
        where: (e) => {
          const mark = (e as SimEventOf<"race.lapsRemaining.crossed">).data;

          return mark.count === count && !(mark.atHalfway && deps.isHalfwayCalled()) && liveRaceCar(e);
        },
      },
      `The leader starts a lap with ${count} laps to go in a race that ends on its lap count, while you are live in the car.`,
      stillAtLaps(count, deps),
    ),
  );
}

/** Contract ids in registration order; a build with no session read has the same ids. */
export const RACE_LAPS_LEFT_SCENARIO_IDS: readonly string[] = buildRaceLapsLeftContracts(NO_READS).map((c) => c.id);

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
export function buildRaceTimeLeftContracts(deps: RaceCountdownContractDeps): readonly ScenarioContract[] {
  const liveRaceCar = createLiveRaceCar(deps.getSessionClass);
  const speakGate = stillAtTime(deps);
  const timeMark = (subject: string, matches: (minutes: number) => boolean, moment: string): ScenarioContract =>
    raceMarkContract(
      `time-left-${subject}`,
      {
        event: "race.timeRemaining.crossed",
        where: (e) => {
          const mark = (e as SimEventOf<"race.timeRemaining.crossed">).data;

          return matches(mark.minutes) && !(mark.atHalfway && deps.isHalfwayCalled()) && liveRaceCar(e);
        },
      },
      `The race clock reaches ${moment} in a race that ends on time, while you are live in the car.`,
      speakGate,
    );

  return [
    timeMark("hourly", isFullHour, "a full number of hours to go, from 23 down to 1,"),
    ...MINUTE_MARKS.map((mark) => timeMark(String(mark), (minutes) => minutes === mark, `${mark} minutes to go`)),
  ];
}

/** Contract ids in registration order; a build with no session read has the same ids. */
export const RACE_TIME_LEFT_SCENARIO_IDS: readonly string[] = buildRaceTimeLeftContracts(NO_READS).map((c) => c.id);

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

// ─── Halfway (issue #1977) ───────────────────────────────────────────────────

/** Stable identifier for the halfway call's opt-in (issue #1977). */
export type RaceHalfwayCalloutId = CalloutIdOf<typeof RACE_HALFWAY_CALLOUTS>;

export const RACE_HALFWAY_SCENARIO_ID = "pit-crew.race-halfway";

/** Scenario id → opt-in id. */
export const SCENARIO_ID_TO_RACE_HALFWAY_ID: Readonly<Record<string, RaceHalfwayCalloutId>> = {
  [RACE_HALFWAY_SCENARIO_ID]: "race-halfway",
};

/** Whether the latest halfway event was called; what a mark flagged `atHalfway` goes by. */
let halfwayCalled = false;

/** Remember whether the halfway event that just arrived is called; `registerPitCrew` starts it at `false`. */
export function noteHalfwayCalled(called: boolean): void {
  halfwayCalled = called;
}

/** Whether the latest halfway event was called. */
export function wasHalfwayCalled(): boolean {
  return halfwayCalled;
}

/** What the family remembers, for the Telemetry Snapshot (#1387): why a mark at halfway stayed quiet. A pure read. */
export function readRaceMarksDebugState(): { halfwayCalled: boolean } {
  return { halfwayCalled };
}

type HalfwayData = SimEventOf<"race.halfway.crossed">["data"];

const halfwayOf = (e: SimEventOf<SimEventName>): HalfwayData => (e as SimEventOf<"race.halfway.crossed">).data;

/** How far off "about" may be, as a share of the number: "about fifty laps" holds with forty eight left. */
const ABOUT = 0.1;

/**
 * How long the halfway call may wait for the radio. A time mark can be left to it
 * up to half a minute after it was published, so it waits that much longer than
 * a mark would have, and the two never go unsaid together.
 */
export const RACE_HALFWAY_MAX_QUEUE_WAIT_MS = RACE_MARK_MAX_QUEUE_WAIT_MS + 30_000;

/** How far the clock may have moved off the published amount: half a minute of rounding, and the wait for the radio. */
const HALFWAY_TIME_TOLERANCE_S = 30 + RACE_HALFWAY_MAX_QUEUE_WAIT_MS / 1000;

/** What is left right now in the halfway event's unit, or `null` when it can't be read. */
function leftNow(unit: HalfwayData["unit"], telemetry: TelemetryData | null): number | null {
  if (unit === "laps") return resolveLapsRemaining(telemetry);

  const seconds = resolveTimeRemainingS(telemetry);

  return seconds === null ? null : Math.round(seconds / 60);
}

function stillAboutHalfway(deps: RaceMarkContractDeps): SpeakGate {
  return {
    description: "Dropped if what is left has moved well off the amount said while it waited for the radio.",
    admit: ({ event }) => {
      if (event === null) return true;

      const { unit, remaining } = halfwayOf(event);
      const telemetry = deps.getLatestTelemetry();

      if (unit === "laps") {
        const left = resolveLapsRemaining(telemetry);

        return left === null || Math.abs(remaining - left) <= remaining * ABOUT;
      }

      const left = resolveTimeRemainingS(telemetry);

      return left === null || Math.abs(remaining * 60 - left) <= HALFWAY_TIME_TOLERANCE_S;
    },
  };
}

/**
 * The halfway contract. It is called once per race and a mark may have been left
 * to it, so unlike a mark it is not given up: a family and group of its own keep
 * the next mark from replacing it, a cut line comes back, and it waits longer.
 * What is left is read as it is spoken, so a late line still says the truth.
 */
export function buildRaceHalfwayContract(deps: RaceMarkContractDeps): ScenarioContract {
  return {
    ...raceMarkContract(
      "halfway",
      { event: "race.halfway.crossed", where: createLiveRaceCar(deps.getSessionClass) },
      "The race is half done, by its laps or its clock, whichever ends it, while you are live in the car. Once per race.",
      stillAboutHalfway(deps),
    ),
    family: "race-halfway",
    supersedeGroup: "race-halfway",
    dropWhenCut: false,
    maxQueueWaitMs: RACE_HALFWAY_MAX_QUEUE_WAIT_MS,
  };
}

/** The opening line the bundled scripts address directly. */
export const RACE_HALFWAY_CLIP_SOURCE = { group: "race-marks", base: "halfway" } as const;

const RACE_HALFWAY_GROUP = "race-halfway";

const oneByOne = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** The most laps said as an exact number, "We have eight laps left."; above it a line may be rounded, so it says "about". */
export const HALFWAY_EXACT_LAPS_MAX = 30;

const EXACT_LAPS: readonly number[] = oneByOne(2, HALFWAY_EXACT_LAPS_MAX);

/**
 * The amounts said with "about", ascending. With {@link EXACT_LAPS}, every mark
 * that can fall on the middle of a race (up to 12 hours, half of the longest
 * one) has a line, since the mark stays quiet for this call and its number must
 * still be said. The 30 here is for 31 and 32 laps.
 */
export const HALFWAY_ABOUT_AMOUNTS: Readonly<Record<HalfwayData["unit"], readonly number[]>> = {
  laps: [30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 125, 150, 175, 200, 300, 400],
  minutes: [
    ...oneByOne(5, 30),
    ...[35, 40, 45, 50, 55, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, 420, 480, 540, 600, 660, 720],
  ],
};

const exactLapsBase = (laps: number): string => `laps-${laps}`;
const aboutBase = (unit: HalfwayData["unit"], amount: number): string => `about-${unit}-${amount}`;

/**
 * The base of the line for what is left: the exact number for a lap count that
 * has one, else the nearest "about" amount (the lower of two as near), or
 * `null` when even that is too far off to be {@link ABOUT}.
 */
export function halfwayAmountBase({ unit, remaining }: HalfwayData): string | null {
  if (unit === "laps" && remaining <= HALFWAY_EXACT_LAPS_MAX) {
    return EXACT_LAPS.includes(remaining) ? exactLapsBase(remaining) : null;
  }

  const nearest = HALFWAY_ABOUT_AMOUNTS[unit].reduce((best, amount) =>
    Math.abs(amount - remaining) < Math.abs(best - remaining) ? amount : best,
  );

  return Math.abs(nearest - remaining) <= remaining * ABOUT ? aboutBase(unit, nearest) : null;
}

/** Every pool `raceMarks.halfwayLeft` can name. */
export const RACE_HALFWAY_CLIP_DRAWS: readonly VarDraw[] = [
  ...EXACT_LAPS.map(exactLapsBase),
  ...(["laps", "minutes"] as const).flatMap((unit) =>
    HALFWAY_ABOUT_AMOUNTS[unit].map((amount) => aboutBase(unit, amount)),
  ),
].map((base) => ({ group: RACE_HALFWAY_GROUP, base, contracts: [RACE_HALFWAY_SCENARIO_ID] }));

/** Registers what the race-mark scripts may name; call before the first `setScripts`. */
export function registerRaceMarksVocabulary(
  engine: IScenarioEngine,
  getLatestTelemetry: RaceMarkContractDeps["getLatestTelemetry"],
): void {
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

  engine.defineVar(
    "raceMarks.halfwayLeft",
    ({ event }) => {
      if (event?.event !== "race.halfway.crossed") return null;

      // Read as the line is spoken: a line replayed after a cut is not gated
      // again, and an exact lap count must hold for one that waited.
      const published = halfwayOf(event);
      const base = halfwayAmountBase({
        unit: published.unit,
        remaining: leftNow(published.unit, getLatestTelemetry()) ?? published.remaining,
      });

      return base === null ? null : poolRef(RACE_HALFWAY_GROUP, base);
    },
    `What is left at halfway, as one whole line from the race-halfway group: "We have eight laps left." for 2 to ${HALFWAY_EXACT_LAPS_MAX} laps, and "We have about fifteen minutes left." for a time or more laps, the nearest amount recorded. What is left is read as the line is spoken. Null when none is within ${ABOUT * 100} percent of it, such as under five minutes, so keep it in an optional clause.`,
    { draws: RACE_HALFWAY_CLIP_DRAWS },
  );
}
