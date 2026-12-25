/**
 * Race marks: how much of the race is left, called at the marks the driver
 * chose (epic #939). Today the laps to go (issue #1975), one contract for each
 * of `RACE_LAPS_REMAINING_MARKS`, on `race.lapsRemaining.crossed`.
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
 * makes the older one untrue, playing or waiting. The default queue wait keeps
 * a mark from being heard long after its lap. A full-course caution silences
 * nothing here (the epic spec's decision 6).
 *
 * **Halfway.** A mark that falls on the race's midpoint arrives flagged
 * `atHalfway` and is called like any other, because nothing else says that
 * number yet. The halfway call (#1977) brings the setting that silences it.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { CalloutIdOf, RACE_LAPS_LEFT_CALLOUTS } from "@iracedeck/callout-settings";
import {
  RACE_LAPS_REMAINING_MARKS,
  type RaceLapsRemainingMark,
  type SessionClass,
  type SimEventOf,
} from "@iracedeck/event-bus";

import type { ScenarioContract } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import { createLiveRaceCar } from "./flag-alerts.js";

/** What the race-mark contracts read beyond their event: the classified session, for the race gate. */
export type RaceMarkContractDeps = {
  getSessionClass: () => SessionClass | null;
};

/** Stable identifier for each laps-to-go mark's opt-in (issue #1975). */
export type RaceLapsLeftCalloutId = CalloutIdOf<typeof RACE_LAPS_LEFT_CALLOUTS>;

/** The scheduling every race mark shares, whatever it counts, so the marks cannot drift apart. */
function raceMarkContract(subject: string, when: ScenarioContract["when"], description: string): ScenarioContract {
  return {
    id: `pit-crew.race-${subject}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.NORMAL,
    queueable: true,
    family: "race-marks",
    supersedeGroup: "race-marks",
    when,
    description,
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
    ),
  );
}

/** Contract ids in registration order; a build with no session read has the same ids. */
export const RACE_LAPS_LEFT_SCENARIO_IDS: readonly string[] = buildRaceLapsLeftContracts({
  getSessionClass: () => null,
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
