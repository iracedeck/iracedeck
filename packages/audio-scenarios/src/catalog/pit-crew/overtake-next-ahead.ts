/**
 * Who is next after a pass (issue #2239): "Sam ahead." or "Car eighty-five
 * ahead.", when the next car in your class is close.
 *
 * It fires on the `overtake.completed` that "Nice pass." uses, but that line is
 * said for only about one pass in three and this one for every pass that
 * qualifies, so it is a contract of its own.
 *
 * **Who, is read as the line is spoken.** The event does not say who is ahead:
 * the car is the class neighbor of that moment, which is never one in the pits,
 * off the track or crawling, and nobody on the first lap or the lap after a
 * caution. If the order changed while the line waited, the right car is named.
 *
 * **Its place in the order** is after "Nice pass." and before the position: it
 * is one heavier than background talk, and it has no `family`, which would let
 * it cut "Nice pass." short. When "Nice pass." isn't said, both this and the
 * position reach an idle radio on the same event, so it must be registered
 * before the position readout.
 *
 * **Not the same car too often.** A car that any line has called the car ahead
 * by name or number within {@link SAME_CAR_AHEAD_MS} is not called again
 * (`isAhead` in `said-about-car.ts`). `calledAhead` is written by this line
 * alone: the briefing waits `BRIEFING_WAIT_AFTER_CALLED_AHEAD_MS` after it.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { SimEventOf } from "@iracedeck/event-bus";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import type { RacingClassNeighborsResolver } from "./briefing.js";
import { carNumberRef } from "./car-number-clip.js";
import type { CarNumberResolver, LiveGapsResolver } from "./gaps.js";
import { defineDriverName, type OtherDriverDeps } from "./other-driver.js";
import { cleanRacingAllows, type CleanRacingDeps, overtakeContextAllows } from "./overtake-gate.js";
import { lastSaid, recordSaid, takeBackSaid } from "./said-about-car.js";

/** The next car is worth a word only when it is closer than this (s). */
export const NEXT_AHEAD_MAX_GAP_SECONDS = 3;

/** A car called the car ahead this recently is not called again. */
export const SAME_CAR_AHEAD_MS = 120_000;

const DRIVER_NAME_VAR = "overtakeNextAhead.driverName";
const CAR_NUMBER_VAR = "overtakeNextAhead.carNumber";

/** The live reads of the line. */
export type OvertakeNextAheadDeps = CleanRacingDeps &
  OtherDriverDeps & {
    getRacingClassNeighbors: RacingClassNeighborsResolver;
    getLiveGaps: LiveGapsResolver;
    getCarNumber: CarNumberResolver;
  };

/** The next car ahead now, or null when nobody is close enough. */
function closeCarAhead(deps: OvertakeNextAheadDeps): number | null {
  const carIdx = deps.getRacingClassNeighbors()?.ahead?.carIdx ?? null;
  const live = deps.getLiveGaps()?.ahead ?? null;

  if (carIdx === null || live === null || live.carIdx !== carIdx) return null;

  if (live.gapSeconds === null || live.lapDelta !== 0) return null;

  return live.gapSeconds >= 0 && live.gapSeconds < NEXT_AHEAD_MAX_GAP_SECONDS ? carIdx : null;
}

/** The car the fire is about: whoever is close ahead now. Null for another event. */
function carOf(ctx: ScenarioContext, deps: OvertakeNextAheadDeps): number | null {
  return ctx.event?.event === "overtake.completed" ? closeCarAhead(deps) : null;
}

/** The car to call, or null when the moment, the gap or a recent line about the same car speaks against it. */
function carToCall(now: number, deps: OvertakeNextAheadDeps): number | null {
  if (!cleanRacingAllows(deps) || !overtakeContextAllows(deps.getOvertakeGate())) return null;

  const carIdx = closeCarAhead(deps);
  const said = carIdx === null ? null : lastSaid(carIdx, "isAhead");

  return said !== null && now - said.at < SAME_CAR_AHEAD_MS ? null : carIdx;
}

/** Registers what the line's script may name. Runs before the contract is defined. */
export function registerOvertakeNextAheadVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCond" | "recordedBases">,
  deps: OvertakeNextAheadDeps,
): void {
  defineDriverName(engine, "overtakeNextAhead", (ctx) => carOf(ctx, deps), deps);

  engine.defineVar(
    CAR_NUMBER_VAR,
    (ctx) => {
      const carIdx = carOf(ctx, deps);

      return carIdx === null ? null : carNumberRef(deps.getCarNumber(carIdx));
    },
    'The number of the next car ahead after a pass, drawn from the car-number group exactly as the sim spells it; each clip already says "car". Nothing when the session cannot spell the number, and then the callout says nothing.',
  );
}

/** Builds the contract (module header). */
export function buildOvertakeNextAheadContract(deps: OvertakeNextAheadDeps): ScenarioContract {
  return {
    id: "pit-crew.overtake-next-ahead",
    description:
      "You gain a place on the track in a race and hold it a few seconds in a clean moment, and the next car in your class is less than three seconds ahead.",
    when: {
      event: "overtake.completed",
      // Asked here too, so that a line with nobody to call takes no place in the queue from another.
      where: (ev) =>
        ev.event === "overtake.completed" &&
        (ev.data as SimEventOf<"overtake.completed">["data"]).fromRetirement !== true &&
        carToCall(Date.now(), deps) !== null,
    },
    speakGate: {
      description:
        "The moment is still clean, the next car in your class is still less than three seconds ahead, and no line has called it the car ahead by name or number in the last two minutes.",
      admit: (ctx) => {
        // An imperative fire is no pass, and its vars resolve to nothing.
        const carIdx = ctx.event === null ? null : carToCall(ctx.now, deps);

        if (carIdx === null) return false;

        // A pack's line may say neither, and then the driver was not told who it is.
        if (ctx.vars[DRIVER_NAME_VAR] || ctx.vars[CAR_NUMBER_VAR]) {
          recordSaid(ctx.event, carIdx, { isAhead: true, calledAhead: true }, ctx.now);
        }

        return true;
      },
      release: takeBackSaid,
    },
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.CHATTER + 1,
    interrupt: false,
    queueable: true,
    // Worth hearing right after the pass or not at all.
    dropWhenCut: true,
  };
}

/** The pools the bundled scripts address by name; the name and the number are vars. */
export const OVERTAKE_NEXT_AHEAD_CLIP_SOURCES = [
  { group: "briefing", base: "who-ahead" },
  // The terse voice's own.
  { group: "briefing", base: "number-ahead" },
] as const;
