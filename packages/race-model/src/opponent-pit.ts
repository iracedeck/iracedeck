/**
 * Which pit entries of the other cars the driver hears about (issues #622,
 * #1728): the leader's, and those of the cars on the player's lap up to two
 * places either way.
 *
 * **Confirmed entries only.** The caller says on which step a car's entry was
 * confirmed ({@link OpponentPitPlaces}). What makes one is the sim's: a car on a
 * racing line that clips the approach has not entered, nor has one leaving its
 * stall. Everything here runs on the confirming step.
 *
 * **Not a car the player just passed (#1728).** A pitting car slows, so a rival
 * right behind it passes it before the line, and would be told that the car
 * behind is pitting. The driver saw it, and the gain has its own call. So a car
 * now behind that was ahead less than {@link OpponentPitInput.justPassedS} ago is
 * left out.
 *
 * **Not a car the driver is looking at (#1994).** One in front on the road, at
 * most {@link OPPONENT_PIT_VISIBLE_AHEAD_S} away, whatever its place: also the
 * leader lapping the player. It counts for nothing, and its cooldown runs, so
 * the same stop is not called once the gap has changed. Without a gap the call
 * is made.
 *
 * **A wave is gathered before it is called (#1995).** The first entry opens it,
 * and it closes once {@link OPPONENT_PIT_WAVE_QUIET_S} have passed without
 * another and no car that would count is still on its way in, or after
 * {@link OPPONENT_PIT_WAVE_MAX_S}. A car stays what it was to the player as it
 * went in. One car or two are called each, three or more as the one that
 * matters most and one call for the others.
 *
 * **Two lines an episode.** Entries less than {@link OPPONENT_PIT_EPISODE_S}
 * apart are one episode. A later wave in it gets what the first left: one car
 * is called, more are one call for all of them. After that it is silent, and
 * every car that still goes in makes the episode last longer. Only the leader
 * is always called. A car whose call the user switched off is in no wave.
 *
 * **The clock** is the session time the positions were read at. While it stands
 * still, every window holds. When it goes back, every window ends, and an entry
 * still to be judged is not a window.
 *
 * **One car's fault costs that car.** Each car is judged as a unit
 * ({@link CarRunner}); one that throws is judged again on the next step
 * (`OpponentPitState.pendingEdges`), and one that throws as its wave closes is
 * left out of it.
 */
import { type CarRunner, runCarDirectly } from "./car-runner.js";
import { GAP_TRACE_MIN_STEP, type ReadonlyProgressTrace } from "./gap-utils.js";
import { forwardLaps } from "./lap-position.js";
import type { OpponentPitCall, OpponentPitCarCall, OpponentPitState, OpponentPitWave } from "./opponent-pit-state.js";
import { readRoadGap } from "./pair-gap.js";

/** How long (s) a wave waits for another car after the last one that went in. */
export const OPPONENT_PIT_WAVE_QUIET_S = 2;

/** The longest (s) a wave is gathered. */
export const OPPONENT_PIT_WAVE_MAX_S = 4;

/** How long (s) after an entry the next one still belongs to the same episode. */
export const OPPONENT_PIT_EPISODE_S = 12;

/** How many lines an episode has room for. */
export const OPPONENT_PIT_EPISODE_LINES = 2;

/** For how long (s) after its entry the same car is not called again. */
export const OPPONENT_PIT_CAR_COOLDOWN_S = 30;

/** How far (s) in front of the player on the road a car may be for its entry not to be called: the driver can see it. */
export const OPPONENT_PIT_VISIBLE_AHEAD_S = 3;

/** Where a car is relative to the pits. */
export type CarPitPlace = "circuit" | "pitLane" | "stall";

/** Every car's place on this step, by car index. */
export type OpponentPitPlaces = {
  /** Its place now; null = not in the world, or not known. */
  readonly current: readonly (CarPitPlace | null)[];
  /** Its last known place before this step; null = none. */
  readonly previous: readonly (CarPitPlace | null)[];
  /** The cars that may be on their way in, their entry not confirmed yet. */
  readonly approaching: readonly number[];
  /** The cars whose entry was confirmed on this step. */
  readonly confirmed: readonly number[];
};

/** A car's place in the race, against the player. */
export type OpponentStanding = {
  /** Its position, in class where the race has classes; 0 = unknown, or not the player's class. */
  readonly position: number;
  /** How many places ahead of the player it is, negative behind; null = not on the player's lap, or not known. */
  readonly placesAhead: number | null;
};

/** Where a car is on the road, and how it got there. */
export type OpponentRoadPlace = {
  /** Its lap-distance reading, raw. */
  readonly lapReading: number;
  /** How far it has driven, in laps, on a scale its trace shares. */
  readonly progress: number;
  /** When it was where; undefined = nothing recorded. */
  readonly trace: ReadonlyProgressTrace | undefined;
};

/** What one step is given. */
export type OpponentPitInput = {
  /** When the positions were read (session time, s); null = the sim gave no time, so the clock stands still; before the first one nothing is called. */
  readonly sessionTime: number | null;
  /** Null = the places are not known on this step: no entries, and those still to be judged wait. */
  readonly places: OpponentPitPlaces | null;
  /** The player's car index; negative = unknown, and then nothing is called. */
  readonly playerCarIdx: number;
  /** The cars that are no competitors. */
  readonly excluded: ReadonlySet<number>;
  /** Whether an entry can be called now: a race, past the green and before the finish. */
  readonly isOpen: boolean;
  /** For how long (s) after the player passes a car its entry is not called: as long as a car slowing for the pits takes to be confirmed. */
  readonly justPassedS: number;
  /** The race order, overall: each car's position, 0 = none. */
  readonly positions: readonly number[];
  /** Where a car with an entry stands; null = not in the world. Asked only then, inside that car's unit. */
  readonly standingOf: (carIdx: number) => OpponentStanding | null;
  /** Where a car is on the road, the player's too; null = not known. Asked only for an entry that would be called. */
  readonly roadPlaceOf: (carIdx: number) => OpponentRoadPlace | null;
  readonly trackLengthMeters: number | null;
  /** Whether the user hears about such a car. */
  readonly isCallEnabled: (relation: OpponentPitCarCall["relation"]) => boolean;
};

const CALL_ORDER: readonly OpponentPitCarCall["relation"][] = ["leader", "ahead", "behind", "nearby"];

/**
 * One step: takes in the entries confirmed on it, and says what to call once a
 * wave is complete.
 *
 * @param runCar - Runs each car's part. Defaults to running it as it is
 * @returns The calls in the order to make them
 */
export function stepOpponentPit(
  slice: OpponentPitState,
  input: OpponentPitInput,
  runCar: CarRunner = runCarDirectly,
): OpponentPitCall[] {
  const isOpen = input.isOpen && input.playerCarIdx >= 0;
  // Before anything below can throw, so that a throw retries this step's entries.
  const { entries, blinked } = settleEntries(slice, input, isOpen);
  const now = followClock(slice, input.sessionTime);

  // No time to open a wave at yet: the entries wait for the first one.
  if (now === null) return [];

  if (slice.episode !== null && now - slice.episode.lastEntryAt > OPPONENT_PIT_EPISODE_S) {
    slice.episode = null;
    // No news any more.
    slice.wave = null;
  }

  const judge: Judge = { slice, input, playerPosition: isOpen ? (input.positions[input.playerCarIdx] ?? 0) : 0, now };

  noteAhead(slice, input.positions, judge.playerPosition, now, runCar);

  if (entries.length > 0) {
    const failed = entries.filter((carIdx) => !runCar(() => takeIn(judge, carIdx)));

    slice.pendingEdges = [...blinked, ...failed];
  }

  // A closed step may be one the sim's data was missing on, so a wave waits for an open one.
  if (!isOpen || slice.wave === null || !isComplete(judge, slice.wave, runCar)) return [];

  const { cars } = slice.wave;

  slice.wave = null;

  return sayWave(slice, settleWave(judge, cars, runCar));
}

/**
 * The cars with an entry to judge on this step: confirmed on it, or still
 * pending from the last. A closed step takes every entry in the world, so none
 * is called once it opens; a pending car out of the world keeps its entry.
 */
function settleEntries(
  slice: OpponentPitState,
  { places, playerCarIdx, excluded }: OpponentPitInput,
  isOpen: boolean,
): { entries: readonly number[]; blinked: readonly number[] } {
  if (places === null || (places.confirmed.length === 0 && slice.pendingEdges.length === 0)) {
    return { entries: [], blinked: [] };
  }

  const inPits = slice.pendingEdges.filter((carIdx) => {
    const place = places.previous[carIdx];

    return place === "pitLane" || place === "stall";
  });
  const blinked = inPits.filter((carIdx) => places.current[carIdx] === null);
  const retried = inPits.filter((carIdx) => places.current[carIdx] === places.previous[carIdx]);
  const entries = isOpen
    ? [...new Set([...places.confirmed, ...retried])]
        .filter((carIdx) => carIdx !== playerCarIdx && !excluded.has(carIdx))
        .sort((a, b) => a - b)
    : [];

  slice.pendingEdges = [...blinked, ...entries];

  return { entries, blinked };
}

/** This step's time on a clock that never runs back: when the sim's does, every window ends. Null = no time has been given yet. */
function followClock(slice: OpponentPitState, sessionTime: number | null): number | null {
  const now = sessionTime ?? slice.readAt;

  if (now !== null && slice.readAt !== null && now < slice.readAt) {
    slice.lastAheadAt = [];
    slice.carCooldownUntil = [];
    slice.wave = null;
    slice.episode = null;
  }

  slice.readAt = now;

  return now;
}

/**
 * Notes who is ahead, and when. The overall order answers it for a class rival
 * too: the class order is the same order without the others.
 */
function noteAhead(
  slice: OpponentPitState,
  positions: readonly number[],
  playerPosition: number,
  now: number,
  runCar: CarRunner,
): void {
  if (playerPosition <= 0) return;

  let carIdx = 0;
  // One closure per step rather than one per car.
  const note = (): void => {
    const position = positions[carIdx] ?? 0;

    if (position > 0 && position < playerPosition) slice.lastAheadAt[carIdx] = now;
  };

  for (; carIdx < positions.length; carIdx++) runCar(note);
}

/** What one step judges a car by. */
type Judge = {
  readonly slice: OpponentPitState;
  readonly input: OpponentPitInput;
  /** 0 = not ranked. */
  readonly playerPosition: number;
  readonly now: number;
};

/** One car's entry: into the wave, unless nobody is to hear of it. */
function takeIn(judge: Judge, carIdx: number): void {
  const { slice, input, now } = judge;
  const call = isCoolingDown(judge, carIdx) ? null : callFor(judge, carIdx);

  if (call === null) return;

  const isSeen = isInSight(input, now, carIdx);

  slice.carCooldownUntil[carIdx] = now + OPPONENT_PIT_CAR_COOLDOWN_S;

  if (isSeen) return;

  slice.wave ??= { openedAt: now, lastEntryAt: now, cars: [] };
  slice.wave.lastEntryAt = now;
  slice.wave.cars.push(call);
  slice.episode = { lastEntryAt: now, lines: slice.episode?.lines ?? 0 };
}

const isCoolingDown = ({ slice, now }: Judge, carIdx: number): boolean =>
  now < (slice.carCooldownUntil[carIdx] ?? -Infinity);

/** What to call for a car as it stands now; null = nothing. */
function callFor(judge: Judge, carIdx: number): OpponentPitCarCall | null {
  const { standingOf, isCallEnabled } = judge.input;

  if (isJustPassed(judge, carIdx)) return null;

  const standing = standingOf(carIdx);

  if (standing === null || standing.position <= 0) return null;

  const relation = relationOf(standing);

  return relation === null || !isCallEnabled(relation) ? null : { relation, carIdx, position: standing.position };
}

/** Asked only while the player is ranked, since the leader is called without that. */
function isJustPassed({ slice, input, playerPosition, now }: Judge, carIdx: number): boolean {
  const isBehind = playerPosition > 0 && (input.positions[carIdx] ?? 0) > playerPosition;

  return isBehind && now - (slice.lastAheadAt[carIdx] ?? -Infinity) < input.justPassedS;
}

/** Whether nobody more is to be waited for. */
function isComplete(judge: Judge, { openedAt, lastEntryAt }: OpponentPitWave, runCar: CarRunner): boolean {
  const { input, now } = judge;

  if (now - openedAt >= OPPONENT_PIT_WAVE_MAX_S) return true;

  if (now - lastEntryAt < OPPONENT_PIT_WAVE_QUIET_S) return false;

  const wouldCount = (carIdx: number): boolean => {
    let counts = false;

    runCar(() => {
      counts = !isCoolingDown(judge, carIdx) && callFor(judge, carIdx) !== null && !isInSight(input, now, carIdx);
    });

    return counts;
  };

  return !(input.places?.approaching ?? []).some(
    (carIdx) => carIdx !== input.playerCarIdx && !input.excluded.has(carIdx) && wouldCount(carIdx),
  );
}

/**
 * The wave when it closes, the most important car first. A car that is back on
 * the circuit never went in, one the player has passed was seen going in, and
 * one whose call was switched off meanwhile is not to be heard of.
 * What a car was as it went in stays: it loses places as it slows for the pits,
 * the leader too, and that is no reason to call it something else. Only its
 * place is read again.
 */
function settleWave(judge: Judge, cars: readonly OpponentPitCarCall[], runCar: CarRunner): OpponentPitCarCall[] {
  const { places, standingOf, isCallEnabled } = judge.input;

  return cars
    .flatMap((entered) => {
      if (places?.current[entered.carIdx] === "circuit" || !isCallEnabled(entered.relation)) return [];

      let call: OpponentPitCarCall | null = entered;

      const isJudged = runCar(() => {
        const position = standingOf(entered.carIdx)?.position ?? 0;

        if (isJustPassed(judge, entered.carIdx)) call = null;
        else if (position > 0) call = { ...entered, position };
      });

      return call === null || !isJudged ? [] : [call];
    })
    .sort((a, b) => CALL_ORDER.indexOf(a.relation) - CALL_ORDER.indexOf(b.relation));
}

/** What is said of a wave, its cars in order of importance, in the room the episode has left. */
function sayWave(slice: OpponentPitState, cars: readonly OpponentPitCarCall[]): OpponentPitCall[] {
  const { episode } = slice;

  if (episode === null) return [];

  const isFirst = episode.lines === 0;
  // In a later wave the leader is called on top of what there is room for.
  const leader = isFirst ? [] : cars.filter(({ relation }) => relation === "leader");
  const others = isFirst ? cars : cars.filter(({ relation }) => relation !== "leader");
  const lines = inLines(others, OPPONENT_PIT_EPISODE_LINES - episode.lines);

  episode.lines += lines.length;

  return [...leader, ...lines];
}

/** The cars in at most `room` lines: each its own, or the first ones and one call for the rest. */
function inLines(cars: readonly OpponentPitCarCall[], room: number): OpponentPitCall[] {
  if (cars.length <= room) return [...cars];

  return room <= 0 ? [] : [...cars.slice(0, room - 1), { relation: "others" }];
}

/** Whether the car is right in front of the player on the road (#1994); false when the gap is not known. */
function isInSight(
  { roadPlaceOf, playerCarIdx, trackLengthMeters }: OpponentPitInput,
  now: number,
  carIdx: number,
): boolean {
  const player = roadPlaceOf(playerCarIdx);
  const car = player === null ? null : roadPlaceOf(carIdx);

  if (player === null || car === null) return false;

  const ahead = forwardLaps(player.lapReading, car.lapReading);

  if (ahead >= 0.5) return false;

  // Nearer than the traces can tell apart: braking hard, it has no crossing time there.
  if (ahead < GAP_TRACE_MIN_STEP) return true;

  const { gapSeconds } = readRoadGap(car, player, ahead, now, trackLengthMeters);

  return gapSeconds !== null && gapSeconds <= OPPONENT_PIT_VISIBLE_AHEAD_S;
}

/** What the car is to the player; null = nobody to hear about. The leader counts on any lap. */
function relationOf({ position, placesAhead }: OpponentStanding): OpponentPitCarCall["relation"] | null {
  if (position === 1) return "leader";

  if (placesAhead === 1) return "ahead";

  if (placesAhead === -1) return "behind";

  return placesAhead === 2 || placesAhead === -2 ? "nearby" : null;
}
