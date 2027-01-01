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
 * **A pit train is one call.** Entries are counted over the last
 * {@link OPPONENT_PIT_AGGREGATE_WINDOW_S}. Below
 * {@link OPPONENT_PIT_AGGREGATE_THRESHOLD} each is called on its own; the one
 * that reaches it makes one call for the rest of the field, and every later one
 * stays silent until the window has been quiet. The flag gates the silence, not
 * the count: entries leaving the window in the middle of an episode must not
 * start the single calls again. The leader is always called, first within a
 * step, and still counts.
 *
 * **The clock** is the session time the positions were read at. While it stands
 * still, every window holds. When it goes back, every window ends, and an entry
 * still to be judged is not a window.
 *
 * **One car's fault costs that car.** Each car is judged as a unit
 * ({@link CarRunner}); one that throws is judged again on the next step
 * (`OpponentPitState.pendingEdges`).
 */
import { type CarRunner, runCarDirectly } from "./car-runner.js";
import { GAP_TRACE_MIN_STEP, type ReadonlyProgressTrace } from "./gap-utils.js";
import { forwardLaps } from "./lap-position.js";
import type { OpponentPitState } from "./opponent-pit-state.js";
import { readRoadGap } from "./pair-gap.js";

/** Over how long (s) near-simultaneous entries are counted. */
export const OPPONENT_PIT_AGGREGATE_WINDOW_S = 12;

/** The entries within the window at which the single calls become one. */
export const OPPONENT_PIT_AGGREGATE_THRESHOLD = 3;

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
};

/** An entry to call: one car's, or that several others are pitting. */
export type OpponentPitCall =
  { relation: "leader" | "ahead" | "behind" | "nearby"; carIdx: number; position: number } | { relation: "others" };

type SingleCall = Exclude<OpponentPitCall, { relation: "others" }>;

/**
 * One step: what to call for the entries confirmed on it.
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

  // No time to open a window at yet: the entries wait for the first one.
  if (now === null) return [];

  pruneWindow(slice, now);

  const playerPosition = isOpen ? (input.positions[input.playerCarIdx] ?? 0) : 0;

  noteAhead(slice, input.positions, playerPosition, now, runCar);

  if (entries.length === 0) return [];

  const found: SingleCall[] = [];
  const failed = entries.filter(
    (carIdx) =>
      !runCar(() => {
        const call = judgeEntry(slice, input, playerPosition, now, carIdx);

        if (call !== null) found.push(call);
      }),
  );
  const calls = collapse(slice, found, now);

  slice.pendingEdges = [...blinked, ...failed];

  return calls;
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
    slice.recentEntries = [];
    slice.aggregateAnnounced = false;
  }

  slice.readAt = now;

  return now;
}

/** Drops the entries that left the window; a window without one ends the episode. */
function pruneWindow(slice: OpponentPitState, now: number): void {
  if (slice.recentEntries.length === 0) return;

  slice.recentEntries = slice.recentEntries.filter((at) => now - at <= OPPONENT_PIT_AGGREGATE_WINDOW_S);

  if (slice.recentEntries.length === 0) slice.aggregateAnnounced = false;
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

/** What to call for one car's entry; null = nothing. */
function judgeEntry(
  slice: OpponentPitState,
  input: OpponentPitInput,
  playerPosition: number,
  now: number,
  carIdx: number,
): SingleCall | null {
  const { positions, standingOf, justPassedS } = input;

  if (now < (slice.carCooldownUntil[carIdx] ?? -Infinity)) return null;

  // Asked only while the player is ranked, since the leader is called without that.
  const isBehind = playerPosition > 0 && (positions[carIdx] ?? 0) > playerPosition;

  if (isBehind && now - (slice.lastAheadAt[carIdx] ?? -Infinity) < justPassedS) return null;

  const standing = standingOf(carIdx);

  if (standing === null || standing.position <= 0) return null;

  const relation = relationOf(standing);

  if (relation === null) return null;

  if (isInSight(input, now, carIdx)) {
    slice.carCooldownUntil[carIdx] = now + OPPONENT_PIT_CAR_COOLDOWN_S;

    return null;
  }

  return { relation, carIdx, position: standing.position };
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
function relationOf({ position, placesAhead }: OpponentStanding): SingleCall["relation"] | null {
  if (position === 1) return "leader";

  if (placesAhead === 1) return "ahead";

  if (placesAhead === -1) return "behind";

  return placesAhead === 2 || placesAhead === -2 ? "nearby" : null;
}

/** Counts the entries and makes one call of a pit train. */
function collapse(slice: OpponentPitState, found: readonly SingleCall[], now: number): OpponentPitCall[] {
  const isLeader = ({ relation }: SingleCall): boolean => relation === "leader";
  const calls: OpponentPitCall[] = [];

  // The leader's own call never trails the one for the others.
  for (const call of [...found.filter(isLeader), ...found.filter((other) => !isLeader(other))]) {
    slice.carCooldownUntil[call.carIdx] = now + OPPONENT_PIT_CAR_COOLDOWN_S;
    slice.recentEntries.push(now);

    if (isLeader(call)) calls.push(call);
    else if (slice.aggregateAnnounced) continue;
    else if (slice.recentEntries.length < OPPONENT_PIT_AGGREGATE_THRESHOLD) calls.push(call);
    else {
      slice.aggregateAnnounced = true;
      calls.push({ relation: "others" });
    }
  }

  return calls;
}
